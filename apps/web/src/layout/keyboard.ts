// What the browser tests of the layout page share: moving with the keyboard
// as a person does, and reading what the made-up server was sent.
import type { Page } from "playwright-core";

/** Presses `key` until the focus is on what `selector` finds. */
export async function reach(page: Page, selector: string, key = "Tab") {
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
export const focused = (page: Page, selector: string, nth: number) =>
  page.waitForFunction(
    ([wanted, at]) =>
      document.activeElement === document.querySelectorAll(wanted)[at],
    [selector, nth] as const,
    { timeout: 10_000 },
  );

/** Opens the menu the focus is on and takes its nth choice, from 0. */
export async function take(page: Page, nth: number) {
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
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (mark) =>
      (performance.getEntriesByName(mark).at(-1) as PerformanceMark | undefined)
        ?.detail as unknown,
    name,
  );

export const focusedText = (page: Page) =>
  page.evaluate(() => document.activeElement?.textContent ?? "");

export const plain = (text: string | null) =>
  (text ?? "").replace(/[\u2068\u2069]/g, "");
