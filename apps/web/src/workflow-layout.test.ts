// Where the steps of a workflow stand on the canvas (#173), for definitions
// of every length and in both directions.
import { WORKFLOW_STEPS_MAX } from "@mediaapp/shared";
import {
  ADD_GAP,
  ADD_SIZE,
  BOX_WIDTH,
  layoutSteps,
  outermostZoom,
  returnPath,
} from "./workflow-layout.ts";

/** `count` steps named by their numbers; `returns` say from where to where. */
const steps = (count: number, returns: Record<number, number> = {}) =>
  Array.from({ length: count }, (_, index) => ({
    key: String(index + 1),
    returnTo: returns[index + 1] === undefined ? null : `${returns[index + 1]}`,
  }));

describe("the canvas of a workflow", () => {
  it("puts the steps in a row, with a line from each to the next", () => {
    for (const count of [0, 1, 2, 7, WORKFLOW_STEPS_MAX]) {
      const { boxes, ways, returns, area } = layoutSteps(steps(count), false);
      expect(boxes.map(({ key }) => key)).toEqual(
        steps(count).map(({ key }) => key),
      );
      boxes.slice(1).forEach(({ x }, index) => {
        expect(x).toBeGreaterThan((boxes[index]?.x ?? 0) + BOX_WIDTH);
      });
      expect(ways).toEqual(
        steps(count)
          .slice(1)
          .map(({ key }, index) => ({ from: String(index + 1), to: key })),
      );
      expect(returns).toEqual([]);
      expect(area).toEqual({
        x: 0,
        y: 0,
        width: (boxes.at(-1)?.x ?? 0) + BOX_WIDTH + ADD_GAP + ADD_SIZE,
      });
    }
  });

  it("is mirrored from right to left", () => {
    const of = steps(6, { 4: 2, 6: 1 });
    const left = layoutSteps(of, false);
    const right = layoutSteps(of, true);
    expect(right.boxes).toEqual(
      left.boxes.map(({ key, x }) => ({
        key,
        x: 0 - x - BOX_WIDTH,
      })),
    );
    expect(right.arrives).toBe(BOX_WIDTH - left.arrives);
    expect(right.leaves).toBe(BOX_WIDTH - left.leaves);
    expect(right.returns).toEqual(left.returns);
    expect(right.area).toEqual({ ...left.area, x: 0 - left.area.width });
    // One more step at the end moves none of the others.
    const more = layoutSteps([...of, ...steps(7).slice(6)], true);
    expect(more.boxes.slice(0, 6)).toEqual(right.boxes);
  });

  it("keeps returns apart, the shortest nearest to the boxes", () => {
    const levels = (returns: Record<number, number>) =>
      Object.fromEntries(
        layoutSteps(steps(9, returns), false).returns.map(({ from, level }) => [
          from,
          level,
        ]),
      );
    // Side by side, one level is enough.
    expect(levels({ 3: 1, 6: 4, 9: 7 })).toEqual({ 3: 1, 6: 1, 9: 1 });
    // One inside another, to one step, and where one starts as one ends.
    expect(levels({ 4: 2, 8: 2 })).toEqual({ 4: 1, 8: 2 });
    expect(levels({ 5: 2, 7: 5 })).toEqual({ 5: 2, 7: 1 });
    expect(levels({ 3: 2, 5: 4, 9: 1 })).toEqual({ 3: 1, 5: 1, 9: 2 });
    // The highest has its place in what is shown.
    const { area } = layoutSteps(steps(9, { 4: 2, 8: 2 }), false);
    expect(area.y).toBeLessThan(layoutSteps(steps(9, { 4: 2 }), false).area.y);
  });

  it("draws no return to a step that is not an earlier one", () => {
    const { returns } = layoutSteps(steps(5, { 2: 2, 3: 4, 4: 9 }), false);
    expect(returns).toEqual([]);
  });

  it("draws a return up, back and down, in either direction", () => {
    expect(returnPath({ x: 500, y: 0 }, { x: 100, y: 0 }, 1)).toBe(
      "M500 0V-16Q500 -28 488 -28H112Q100 -28 100 -16V0",
    );
    expect(returnPath({ x: 100, y: 0 }, { x: 500, y: 0 }, 2)).toBe(
      "M100 0V-44Q100 -56 112 -56H488Q500 -56 500 -44V0",
    );
  });

  it("goes out far enough for the longest on the smallest phone", () => {
    const all = layoutSteps(steps(WORKFLOW_STEPS_MAX), false);
    expect(all.area.width * outermostZoom(all)).toBeLessThan(288);
    const one = layoutSteps(steps(1), false);
    expect(outermostZoom(one)).toBeGreaterThan(0.25);
    // A step with many problems is a tall box.
    expect(700 * outermostZoom(one, 5)).toBeLessThan(124);
  });
});
