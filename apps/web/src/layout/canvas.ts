// What the browser tests of a workflow's canvas (#173) share: where things
// are on the page, as a person sees them.
import type { Page } from "playwright-core";

export const BOX = "[data-canvas] [data-step]";

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the canvas and each step's box are on the page. */
export const places = (page: Page) =>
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
export const view = (page: Page) =>
  page.evaluate(() => {
    const { a, e, f } = new DOMMatrix(
      getComputedStyle(
        document.querySelector(".react-flow__viewport") as Element,
      ).transform,
    );
    return { zoom: a, x: e, y: f };
  });

/** Waits until the canvas has its first view, and for any later one. */
export const placed = (page: Page) =>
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

export const inside = (box: Place, canvas: Place) =>
  box.x >= canvas.x &&
  box.y >= canvas.y &&
  box.x + box.width <= canvas.x + canvas.width &&
  box.y + box.height <= canvas.y + canvas.height;

/** Where each line of a kind starts and ends on the page. */
export const lines = (page: Page, kind: string) =>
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
export const touched = (
  boxes: readonly Place[],
  { x, y }: { x: number; y: number },
) =>
  boxes.findIndex(
    (box) =>
      x > box.x - 4 &&
      x < box.x + box.width + 4 &&
      y > box.y - 4 &&
      y < box.y + box.height + 4,
  ) + 1;
