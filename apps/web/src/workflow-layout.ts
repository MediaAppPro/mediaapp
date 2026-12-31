// Where a workflow definition's steps stand on the canvas (#173). Nobody
// places a box: the order alone decides. The steps stand in one row in the
// reading direction, their tops on one line, so every way forward is a
// straight line. An approval's return runs back above the boxes, each on a
// level of its own where two would lie on each other. All in the canvas's
// own units, which are pixels at its natural size.

/** How wide a box is; its height follows what it says. */
export const BOX_WIDTH = 256;
/** Between a box and the next, with the arrow and the button on it. */
const GAP = 80;
/** The button that adds a step after a box: how far from it, and its size. */
export const ADD_GAP = 18;
export const ADD_SIZE = 44;
/** How far down a box the way forward meets it: at its name. */
export const WAY_TOP = 28;
/** Between two levels of returns, and from the boxes to the first. */
const LEVEL = 28;
/** Where on a box's top a return arrives, and where it leaves. */
const ARRIVES = BOX_WIDTH / 4;
const LEAVES = BOX_WIDTH - ARRIVES;
/** How round the corners of a return are. */
const CORNER = 12;

interface Placed {
  key: string;
  returnTo: string | null;
}

interface StepLine {
  from: string;
  to: string;
}

export interface StepLayout {
  /**
   * The left of each box, in the order of the steps; every top is 0. The
   * first is always at the same place, however many there are.
   */
  boxes: { key: string; x: number }[];
  /** From each step to the next. */
  ways: StepLine[];
  /** From an approval back to its step; `level` counts up from the boxes. */
  returns: (StepLine & { level: number })[];
  /** Where on a box, from its left, a return arrives and leaves. */
  arrives: number;
  leaves: number;
  /** What everything takes, but for the height of the boxes. */
  area: { x: number; y: number; width: number };
}

export function layoutSteps(
  steps: readonly Placed[],
  rtl: boolean,
): StepLayout {
  const step = BOX_WIDTH + GAP;
  const places = new Map(steps.map(({ key }, index) => [key, index]));
  // After the last box is the last button.
  const width = Math.max(steps.length, 1) * step - GAP + ADD_GAP + ADD_SIZE;
  // A return is drawn only to an earlier step; the server refuses any other.
  const spans = steps.flatMap(({ key, returnTo }, from) => {
    const to = returnTo === null ? undefined : places.get(returnTo);
    return to === undefined || to >= from
      ? []
      : [
          {
            line: { from: key, to: returnTo as string },
            start: to * step + ARRIVES,
            end: from * step + LEAVES,
          },
        ];
  });
  // The shortest is the nearest to the boxes; one it lies under goes above.
  const drawn: ((typeof spans)[number] & { level: number })[] = [];
  for (const span of [...spans].sort(
    (a, b) => a.end - a.start - (b.end - b.start) || a.start - b.start,
  )) {
    const under = drawn
      .filter(({ start, end }) => start <= span.end && span.start <= end)
      .map(({ level }) => level);
    drawn.push({ ...span, level: Math.max(0, ...under) + 1 });
  }
  const top = Math.max(0, ...drawn.map(({ level }) => level)) * LEVEL;
  return {
    boxes: steps.map(({ key }, index) => ({
      key,
      x: rtl ? 0 - index * step - BOX_WIDTH : index * step,
    })),
    ways: steps.slice(1).map(({ key }, index) => ({
      from: steps[index]?.key as string,
      to: key,
    })),
    returns: spans.map(({ line }) => ({
      ...line,
      level: drawn.find((one) => one.line === line)?.level as number,
    })),
    arrives: rtl ? LEAVES : ARRIVES,
    leaves: rtl ? ARRIVES : LEAVES,
    area: { x: rtl ? 0 - width : 0, y: 0 - top, width },
  };
}

/** A return's line: up from the approval, back, and down to its step. */
export function returnPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  level: number,
): string {
  const y = Math.min(from.y, to.y) - level * LEVEL;
  const back = to.x < from.x ? -CORNER : CORNER;
  return [
    `M${from.x} ${from.y}`,
    `V${y + CORNER}`,
    `Q${from.x} ${y} ${from.x + back} ${y}`,
    `H${to.x - back}`,
    `Q${to.x} ${y} ${to.x} ${y + CORNER}`,
    `V${to.y}`,
  ].join("");
}

/**
 * How far out the canvas goes: the longest definition fits the smallest
 * phone, upright or on its side, and a short one does not shrink to a dot.
 * `lines` is how many problems the step with the most of them shows.
 */
export const outermostZoom = ({ area }: StepLayout, lines = 0) =>
  Math.min(0.5, 240 / area.width, 120 / (400 + lines * 80 - area.y));
